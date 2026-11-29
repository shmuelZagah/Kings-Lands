import test from 'node:test';
import assert from 'node:assert/strict';
import { BuildingModelFactory } from '../../src/render/buildingModelFactory.js';

// The Studio poses every part (clip tracks keyed by part id, deltas from the part's rest transform) and the body (torso, no clamp).
// The game must show exactly the same.
const part = { id: 'p1', kind: 'model', name: 'Flag', enabled: true, minLevel: 1, pos: [1, 2, 3], rot: [0, 0.5, 0], scale: [1, 1, 1], model: { type: 'primitive', ref: 'box', primitive: { shape: 'box', size: [1, 1, 1], color: '#fff' } } };
const clip = (tracks) => ({ mode: 'keyframes', duration: 1, loop: true, tracks, events: [] });

function setup(idle) {
  const f = new BuildingModelFactory();
  f.setDataSources({
    buildingsSource: { buildings: { tower: { footprintRadiusMeters: 5, maxLevel: 1, parts: [part] } } },
    buildingVisualsSource: { animations: { keyframes: { building_idle: idle } } }
  });
  const actor = f.createBuildingActor({ type: 'tower', team: 1, footprintRadiusMeters: 5, level: 1 });
  const st = { level: 1, isCompleted: true, hp: 100, maxHp: 100 };
  return { f, actor, st };
}

test('game poses model parts from the clip (rest + delta) like the Studio', () => {
  const { f, actor, st } = setup(clip({ p1: [{ t: 0, pos: [0, 1, 0], rot: [0, 0.25, 0] }, { t: 1, pos: [0, 1, 0], rot: [0, 0.25, 0] }] }));
  f.updateBuildingLiveState(actor, st, null, 0.016);
  const h = actor.partHolders.get('p1');
  assert.deepEqual([h.position.x, h.position.y, h.position.z], [1, 3, 3]);
  assert.ok(Math.abs(h.rotation.y - 0.75) < 1e-6);
});

test('game does not clamp a negative torso height (build_construct rises from the ground)', () => {
  const { f, actor, st } = setup(clip({ torso: [{ t: 0, pos: [0, -1.2, 0] }, { t: 1, pos: [0, -1.2, 0] }] }));
  f.updateBuildingLiveState(actor, st, null, 0.016);
  assert.ok(Math.abs(actor.bodyGroup.position.y + 1.2) < 1e-6);
});

test('a building without a clip keeps its parts at rest', () => {
  const { f, actor, st } = setup(null);
  f.updateBuildingLiveState(actor, st, null, 0.016);
  const h = actor.partHolders.get('p1');
  assert.deepEqual([h.position.x, h.position.y, h.position.z], [1, 2, 3]);
});

test('under construction with a build_construct clip the clip rises the body (no extra progress squash); level-up has no scale pulse', () => {
  const f = new BuildingModelFactory();
  f.setDataSources({
    buildingsSource: { buildings: { tower: { footprintRadiusMeters: 5, maxLevel: 3, parts: [] } } },
    buildingVisualsSource: { animations: { keyframes: { building_build_construct: clip({ torso: [{ t: 0, pos: [0, -1.2, 0] }, { t: 1, pos: [0, 0, 0] }] }) } } }
  });
  const actor = f.createBuildingActor({ type: 'tower', team: 1, footprintRadiusMeters: 5, level: 1 });
  f.updateBuildingLiveState(actor, { level: 1, isCompleted: false, buildProgressPermille: 0, hp: 10, maxHp: 100 }, null, 0.016);
  assert.equal(actor.bodyGroup.scale.y, 1);
  assert.ok(Math.abs(actor.bodyGroup.position.y + 1.2) < 1e-6, "construction starts exactly at the first key (y=" + actor.bodyGroup.position.y + ")");
  const actor2 = f.createBuildingActor({ type: 'tower', team: 1, footprintRadiusMeters: 5, level: 1 });
  f.updateBuildingLiveState(actor2, { level: 1, isCompleted: true, hp: 100, maxHp: 100 }, null, 0.016);
  f.updateBuildingLiveState(actor2, { level: 2, isCompleted: true, hp: 100, maxHp: 100 }, null, 0.016);
  assert.equal(actor2.bodyGroup.scale.x, 1, 'no pulse at level-up');
});
