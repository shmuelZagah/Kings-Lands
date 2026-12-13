import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/data/dataRegistry.js'; // load the registry first: labSync and dataRegistry import each other
import { inspectGlbScene, buildSkinnedUnitFromScene } from '../../src/tools/import/glbToSkinnedUnit.js';
import { buildKeyframeClipsFromGlb, guessAnimationSlot } from '../../src/tools/import/glbAnimations.js';
import { ensureUnitStatsForVisualUnit } from '../../src/tools/labSync.js';

const I = () => Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const T = (x, y, z) => { const m = I(); m[12] = x; m[13] = y; m[14] = z; return m; };
const node = (index, name, parent, children, ty) => ({ index, name, parent, children, local: T(0, ty, 0), world: null, translation: [0, ty, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

/** A tiny rigged "person": hips -> spine -> head, one skinned slab, one 1 s walk clip. */
function tinyScene() {
  const nodes = [node(0, 'mixamorig:Hips', -1, [1], 1), node(1, 'mixamorig:Spine', 0, [2], 0.5), node(2, 'mixamorig:Head', 1, [], 0.5)];
  const w = (n) => (n.world = n.parent < 0 ? n.local : (() => { const p = w(nodes[n.parent]); const m = I(); for (let i = 0; i < 16; i++) m[i] = p[i]; m[12] += n.local[12]; m[13] += n.local[13]; m[14] += n.local[14]; return m; })());
  nodes.forEach(w);
  const ib = nodes.map((n) => { const m = I(); m[13] = -n.world[13]; return m; });
  const pos = [], idx = [], joints = [], weights = [];
  for (let k = 0; k < 6; k++) { const y = k * 0.4; pos.push(-0.2, y, 0, 0.2, y, 0, 0, y + 0.2, 0); const j = Math.min(2, Math.floor(k / 2)); for (let q = 0; q < 3; q++) { joints.push(j, 0, 0, 0); weights.push(1, 0, 0, 0); } idx.push(k * 3, k * 3 + 1, k * 3 + 2); }
  return {
    nodes, skins: [{ skeleton: -1, joints: [0, 1, 2], inverseBind: ib }],
    primitives: [{ node: 0, skin: 0, name: 'body', positions: Float32Array.from(pos), indices: Uint32Array.from(idx), colors: new Uint8Array(pos.length).fill(180), joints: Uint16Array.from(joints), weights: Float32Array.from(weights) }],
    animations: [{ name: 'Walking', duration: 1, channels: [{ targetNode: 1, targetName: 'mixamorig:Spine', path: 'rotation', interpolation: 'LINEAR', valueSize: 4, times: Float32Array.from([0, 0.5, 1]), values: Float32Array.from([0, 0, 0, 1, 0.2, 0, 0, 0.98, 0, 0, 0, 1]) }] }],
    warnings: []
  };
}

test('a rigged scene becomes a skinned unit (the studio flags it as a base template: no stats, not in the Units Lab)', () => {
  const scene = tinyScene();
  const info = inspectGlbScene(scene);
  assert.equal(info.hasSkin, true);
  assert.equal(info.boneCount, 3);
  assert.equal(info.animations.length, 1);
  assert.equal(guessAnimationSlot('Walking'), 'walk');
  const { unit } = buildSkinnedUnitFromScene(scene, { id: 'tiny', displayName: 'Tiny', race: 'human', sourceName: 't.glb', budgets: [12, 6, 3] });
  assert.equal(unit.type, 'skinned_3d');
  assert.ok(unit.skeleton.bones.length >= 3);
  assert.ok(unit.skinnedMesh.vertices.length > 0);
  assert.equal(ensureUnitStatsForVisualUnit({ units: {} }, { units: { tiny: { ...unit, isBaseTemplate: true } } }, 'tiny', { ...unit, isBaseTemplate: true }), false, 'a base template never becomes a game unit');
  const stats = { units: {} };
  assert.equal(ensureUnitStatsForVisualUnit(stats, { units: { tiny: unit } }, 'tiny', unit), true);
  assert.equal(stats.units.tiny.name, 'Tiny');
});

test('embedded animation becomes a keyframe clip on the skinned unit', () => {
  const scene = tinyScene();
  const { unit } = buildSkinnedUnitFromScene(scene, { id: 'tiny', displayName: 'Tiny', race: 'human', sourceName: 't.glb', budgets: [12, 6, 3] });
  const clips = buildKeyframeClipsFromGlb(scene, [{ clipIndex: 0, targetSlot: 'walk', rootMotionMode: 'bob_only' }], unit, { clipKeyFn: (slot) => `tiny_${slot}` });
  const clip = clips.tiny_walk;
  assert.ok(clip, 'clip created');
  assert.ok(Object.keys(clip.tracks).length > 0, 'has bone tracks');
});
