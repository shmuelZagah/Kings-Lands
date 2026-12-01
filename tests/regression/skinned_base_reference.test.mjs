import test from 'node:test';
import assert from 'node:assert/strict';
import { attachSkinnedBases, setSkinnedBase, clearSkinnedBase } from '../../src/data/skinnedBase.js';

const mk = () => ({ units: { hero: { type: 'skinned_3d', skeleton: { bones: [{ name: 'hips' }] }, skinnedMesh: { vertices: [1, 2, 3] } }, guard: { displayName: 'Guard' } } });

test('a unit references the base skeleton/mesh (same objects), and saving does not copy them', () => {
  const d = mk();
  assert.ok(setSkinnedBase(d, 'guard', 'hero'));
  assert.equal(d.units.guard.skeleton, d.units.hero.skeleton);
  assert.equal(d.units.guard.skinnedMesh, d.units.hero.skinnedMesh);
  const saved = JSON.parse(JSON.stringify(d));
  assert.equal(saved.units.guard.skeleton, undefined);
  assert.equal(saved.units.guard.skinnedBase, 'hero');
  attachSkinnedBases(saved);                          // after reload it is re-attached
  assert.equal(saved.units.guard.skeleton.bones[0].name, 'hips');
  assert.equal(saved.units.guard.type, 'skinned_3d');
});

test('clearing the reference removes everything', () => {
  const d = mk();
  setSkinnedBase(d, 'guard', 'hero');
  clearSkinnedBase(d, 'guard');
  assert.equal(d.units.guard.skeleton, undefined);
  assert.equal(d.units.guard.type, undefined);
});
