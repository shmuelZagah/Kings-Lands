import test from 'node:test';
import assert from 'node:assert/strict';
import { UnitCollisionSystem } from '../../src/sim/systems/unitCollisionSystem.js';
import { MovementSystem } from '../../src/sim/systems/movementSystem.js';

const FX = 1024;
const nav = { obstacles: null, sampleHeightAtWorldFx: () => 0 };
const house = { id: 7, type: 'house', hp: 10, isDestroyed: false, xFx: 0, zFx: 0, footprintRadiusMeters: 4 };
const bMap = new Map([[7, house]]);

test('a point inside a building is pushed out, unless that building is the one whose door it uses', () => {
  const cs = new UnitCollisionSystem({}, nav, () => ({}));
  const pushed = cs.clampPointOutsideBuildingsFx(1 * FX, 0, 1536, bMap, [7]);
  assert.ok(Math.abs(pushed.xFx) > 4 * FX, 'pushed out of the footprint circle');
  const free = cs.clampPointOutsideBuildingsFx(1 * FX, 0, 1536, bMap, [7], 7);
  assert.equal(free.xFx, 1 * FX, 'door building ignored');
});

test('door pass: just-recruited company and workers next to a drop-off walk through, far ones do not', () => {
  const ms = Object.create(MovementSystem.prototype);
  const gs = { entities: new Map(), constructionSystem: { buildings: new Map([[7, { ...house, isCompleted: true }]]), sortedBuildingIds: [7], buildingDefs: { house: { isResourceDropoff: true } } } };
  const recruit = { anchorXFx: 6 * FX, anchorZFx: 0, exitBuildingId: 7, unitType: 'swordsman', id: 1, memberIds: [] };
  ms._refreshDoorPass(recruit, gs);
  assert.equal(recruit.doorPassBuildingId, 7);
  recruit.anchorXFx = 40 * FX;
  ms._refreshDoorPass(recruit, gs);
  assert.equal(recruit.doorPassBuildingId, 0);
  assert.equal(recruit.exitBuildingId, 0, 'cleared once it left the door area');
  const worker = { anchorXFx: 8 * FX, anchorZFx: 0, unitType: 'worker', memberIds: [] };
  ms._refreshDoorPass(worker, gs);
  assert.equal(worker.doorPassBuildingId, 7);
  const soldier = { anchorXFx: 8 * FX, anchorZFx: 0, unitType: 'swordsman', memberIds: [] };
  ms._refreshDoorPass(soldier, gs);
  assert.equal(soldier.doorPassBuildingId, 0, 'a passing soldier still goes around the house');
});

test('door pass: company whose muster spot is far ahead keeps the pass while its units are still inside / spawning', () => {
  const ms = Object.create(MovementSystem.prototype);
  const h = { ...house, isCompleted: true, activeDoorSpawns: [] };
  const entities = new Map([[1, { x: 1 * FX, z: 0 }]]);
  const gs = { entities, constructionSystem: { buildings: new Map([[7, h]]), sortedBuildingIds: [7], buildingDefs: { house: {} } } };
  const comp = { id: 5, anchorXFx: 14.5 * FX, anchorZFx: 0, exitBuildingId: 7, unitType: 'worker', memberIds: [1] };
  ms._refreshDoorPass(comp, gs);
  assert.equal(comp.doorPassBuildingId, 7, 'a member still inside the footprint keeps the pass');
  entities.get(1).x = 30 * FX;
  h.activeDoorSpawns = [{ companyId: 5 }];
  ms._refreshDoorPass(comp, gs);
  assert.equal(comp.doorPassBuildingId, 7, 'still spawning keeps the pass');
  h.activeDoorSpawns = [];
  ms._refreshDoorPass(comp, gs);
  assert.equal(comp.doorPassBuildingId, 0);
});
