/**
 * Builders walk up to the building's HITBOX: a hitbox that reaches further out than the footprint
 * must move the approach point / arrival radius out with it, so the builders never circle a spot they cannot reach.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConstructionSystem } from '../../src/sim/systems/constructionSystem.js';

const box = (x, z, w, d) => ({ id: 'b', shape: 'box', enabled: true, pos: [x, 1, z], size: [w, 2, d], rotY: 0, rotX: 0, rotZ: 0 });

test('builder reach radius follows the far edge of the hitboxes, not only the footprint radius', () => {
  const cs = Object.create(ConstructionSystem.prototype);
  cs._reachCache = new WeakMap();
  const plain = { footprintRadiusMeters: 4, colliders: null };
  assert.equal(cs._builderReachRadiusMeters(plain), 4, 'no hitbox: footprint radius');
  const small = { footprintRadiusMeters: 4, colliders: [box(0, 0, 2, 2)] };
  assert.equal(cs._builderReachRadiusMeters(small), 4, 'hitbox inside the footprint changes nothing');
  const big = { footprintRadiusMeters: 4, colliders: [box(0, 0, 20, 20)] };
  assert.ok(cs._builderReachRadiusMeters(big) >= 10, 'a 20 m hitbox pushes the reach out to its edge');
  const offset = { footprintRadiusMeters: 4, colliders: [box(10, 0, 4, 4)] };
  assert.ok(cs._builderReachRadiusMeters(offset) >= 12, 'an off-centre hitbox counts from the building centre');
});
